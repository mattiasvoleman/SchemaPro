import type { UserRole } from "@/lib/types";

/*
 * The handbooks in the app (/handbok/…). The text is docs/manual's own files,
 * read when the web is built (app/[locale]/handbok/[manual]/route.ts): there
 * is no copy to keep up to date. Swedish only, whatever the interface's
 * language.
 */

/** The address's last part, and the file in docs/manual it shows. */
export const HANDBOOKS = {
  anvandare: "anvandarmanual.html",
  larare: "lararmanual.html",
  vardnadshavare: "vardnadshavarmanual.html",
} as const;

export type Handbook = keyof typeof HANDBOOKS;

/** A handbook the menu links to, and the message (handbook.*) that names the link. */
export interface MenuHandbook {
  handbook: Handbook;
  label: "menu" | "menuAdmin" | "menuTeacher";
}

/**
 * One per role, and none for a pupil. An administrator who also teaches
 * (Users.teaches) has the administrator's and the teacher's, so each name says
 * whose it is.
 */
export function handbooksOfMenu(role: UserRole, teaches: boolean): MenuHandbook[] {
  if (role === "SCHOOL_ADMIN") {
    return teaches
      ? [{ handbook: "anvandare", label: "menuAdmin" }, { handbook: "larare", label: "menuTeacher" }]
      : [{ handbook: "anvandare", label: "menu" }];
  }
  if (role === "TEACHER") return [{ handbook: "larare", label: "menu" }];
  return role === "GUARDIAN" ? [{ handbook: "vardnadshavare", label: "menu" }] : [];
}

/** A section of the administrator's handbook a page points to: its anchor and the number the reader sees. lib/handbook.test.ts holds them to the file. */
export const FIRST_SCHEDULE_SECTION = { anchor: "s39", number: "3.9" } as const;

export function handbookPath(handbook: Handbook, anchor?: string): `/handbok/${string}` {
  return anchor ? `/handbok/${handbook}#${anchor}` : `/handbok/${handbook}`;
}

/**
 * Where a sign-in goes back to when it was a handbook that asked for it:
 * "anvandare" or "anvandare#s39" become that handbook's path. Anything else is
 * no destination at all, so nothing in an address or a cookie can send the
 * person anywhere but to one of the three handbooks.
 */
export function handbookReturn(value: unknown): `/handbok/${string}` | null {
  if (typeof value !== "string") return null;
  const match = /^(anvandare|larare|vardnadshavare)(?:#([a-z0-9-]{1,40}))?$/.exec(value);
  return match ? handbookPath(match[1] as Handbook, match[2]) : null;
}

/** The cookie that carries the return past a school-account sign-in (login-form.tsx writes it, /auth/callback reads it). */
export const HANDBOOK_RETURN_COOKIE = "rastra-handbok";
