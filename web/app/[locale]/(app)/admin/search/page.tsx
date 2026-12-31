"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useProfile } from "@/components/profile-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/load-error";
import { SearchField } from "@/components/ui/search-field";
import { SectionCard } from "@/components/ui/section-card";
import { api } from "@/lib/api";
import { MIN_SEARCH, opensPage, personLinks, timetableOf, type SearchView } from "@/lib/school-search";

/**
 * Sök: the school's classes, rooms and people by name, at most twenty hits. Asked when the reader presses Sök or Enter and not as they type, so that the läslogg names what was
 * looked for and not every beginning of it. The text goes in the request's body and never in an address.
 */
export default function SearchPage() {
  const t = useTranslations("search");
  const tRoles = useTranslations("roles");
  const { profile } = useProfile();
  const timetables = opensPage(profile.adminProfile === undefined ? "FULL" : profile.adminProfile, "/admin/timetable");
  const [text, setText] = useState("");
  const search = useMutation({ mutationFn: (asked: string) => api.post<SearchView>("/api/v1/search", { text: asked }) });
  const view = search.data;
  const found = view ? view.groups.length + view.rooms.length + view.people.length : 0;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const asked = text.trim();
    if (asked.length >= MIN_SEARCH) search.mutate(asked);
  };

  const linkTo = (href: string, label: string, name: string) => (
    <Link key={href} href={href} aria-label={t("linkFor", { link: label, name })} className="text-sm underline underline-offset-4">
      {label}
    </Link>
  );
  const places = (id: "groups" | "rooms", per: "group" | "room", rows: SearchView["rooms"]) =>
    rows.length > 0 ? (
      <SectionCard id={`search-${id}`} title={t(id)}>
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="font-medium">{row.name}</span>
              {timetables ? linkTo(timetableOf(per, row.id), t("timetable"), row.name) : null}
            </li>
          ))}
        </ul>
      </SectionCard>
    ) : null;

  return (
    <Page>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <form role="search" onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <SearchField id="school-search" label={t("label")} value={text} onValueChange={setText} autoFocus maxLength={100} />
        <Button type="submit" disabled={search.isPending}>
          {t("submit")}
        </Button>
      </form>
      {/* Always there, so that a screen reader is told what a search found. */}
      <p role="status" className="text-sm text-muted-foreground">
        {view ? `${found === 0 ? t("none") : t("found", { count: found })}${view.more ? ` ${t("more")}` : ""}` : null}
      </p>
      {search.isError ? <LoadError title={t("failed")} hint={t("failedHint")} headingLevel={2} /> : null}
      {view ? (
        <>
          {places("groups", "group", view.groups)}
          {places("rooms", "room", view.rooms)}
          {view.people.length > 0 ? (
            <SectionCard id="search-people" title={t("people")}>
              <ul className="divide-y">
                {view.people.map((person) => {
                  const name = `${person.firstName} ${person.lastName}`;
                  return (
                    <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{name}</span>
                        <Badge variant="secondary">{tRoles(person.role)}</Badge>
                        {person.className ? <span className="text-sm text-muted-foreground">{person.className}</span> : null}
                        {person.isActive ? null : <Badge variant="outline">{t("inactive")}</Badge>}
                      </span>
                      <span className="flex flex-wrap gap-3">{personLinks(person, timetables).map((link) => linkTo(link.href, t(link.key), name))}</span>
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
