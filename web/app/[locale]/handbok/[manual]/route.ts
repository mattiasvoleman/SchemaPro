import { readFileSync } from "node:fs";
import { join } from "node:path";
import { routing } from "@/i18n/routing";
import { HANDBOOKS, type Handbook } from "@/lib/handbook";
import { handbookPage } from "@/lib/handbook-page";

/*
 * /handbok/anvandare, /handbok/larare and /handbok/vardnadshavare: a handbook
 * of docs/manual, made when the web is built and served as it was made. The
 * files stand beside web/, not in it, so they are read at build time and only
 * then: a build that cannot read one fails, and the running app never looks
 * for them. proxy.ts asks for a sign-in, as for every page not listed there.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return routing.locales.flatMap((locale) => Object.keys(HANDBOOKS).map((manual) => ({ locale, manual })));
}

export async function GET(_request: Request, { params }: { params: Promise<{ manual: string }> }) {
  const { manual } = await params;
  const folder = join(process.cwd(), "..", "docs", "manual");
  const html = readFileSync(join(folder, HANDBOOKS[manual as Handbook]), "utf8");
  const css = readFileSync(join(folder, "manual.css"), "utf8");
  return new Response(handbookPage(html, css), { headers: { "content-type": "text/html; charset=utf-8" } });
}
