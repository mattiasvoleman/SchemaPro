"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { keepFocus, useAccess, useLeaveGuard } from "@/components/onboarding/access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/search-field";
import { SectionCard } from "@/components/ui/section-card";
import { Link } from "@/i18n/navigation";
import { apiErrorText } from "@/lib/api-error-text";
import { callable } from "@/lib/call-home";
import { useRegister, useSaved } from "@/lib/pupil-onboarding-queries";
import { SECTIONS, type PupilOnboarding } from "@/lib/pupil-onboarding";
import { useCrudMutations, useGuardianLinkActions } from "@/lib/queries";
import { filterByQuery } from "@/lib/search";
import type { Person } from "@/lib/types";

const EMPTY = { firstName: "", lastName: "", email: "", phone: "" };
const SHOWN = 8;
const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`;

/** A guardian's number: a link to call from where the text holds one (callable), else the text alone. */
function GuardianPhone({ phone }: { phone: string }) {
  const dials = callable(phone);
  return dials === null ? (
    <span className="block">{phone}</span>
  ) : (
    <a className="block w-fit underline underline-offset-4" href={`tel:${dials}`}>
      {phone}
    </a>
  );
}

/** The person the address already belongs to, and what can be done with that. */
type Taken = { person: Person; as: "guardian" | "linked" | "ended" | "other" };

/**
 * Vårdnadshavare: who is linked; search first, among the guardians the school already has; then a new one. An address the
 * school already has is never answered with an error: an active guardian who has it is offered to be linked, and one who
 * has left is said to have left.
 */
export function GuardiansSection({ data }: { data: PupilOnboarding }) {
  const t = useTranslations("pupilOnboarding");
  const tPeople = useTranslations("people");
  const tCommon = useTranslations("common");
  const tRoles = useTranslations("roles");
  const { writes, writersOf } = useAccess();
  const saved = useSaved();
  const links = useGuardianLinkActions();
  const mutations = useCrudMutations<Record<string, unknown>>("/api/v1/users", [["people"]]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [unlinking, setUnlinking] = useState<{ linkId: string; name: string } | null>(null);
  // Whether the dialog closes on an unlinked guardian, whose button then goes: the section takes the focus instead of it.
  const unlinked = useRef(false);
  const [busy, setBusy] = useState(false);
  const searching = query.trim().length >= 2;
  const register = useRegister(searching);

  const linked = new Set(data.guardians.map((guardian) => guardian.guardianId));
  const matches = searching
    ? filterByQuery(
        (register.data ?? []).filter((person) => person.role === "GUARDIAN" && person.isActive && !linked.has(person.id)),
        query,
        (person) => [person.firstName, person.lastName, person.email],
      )
    : [];

  /** One save at a time; `busy` also keeps a second press of a button out. */
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      await saved();
      keepFocus(SECTIONS.guardians);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setBusy(false);
    }
  };

  const link = (person: Person) =>
    run(async () => {
      await links.link.mutateAsync({ guardianId: person.id, studentId: data.pupil.id });
      toast.success(t("linked", { name: fullName(person) }));
      setQuery("");
      setTaken(null);
      setForm(EMPTY);
      setAdding(false);
    });

  const create = () =>
    run(async () => {
      const email = form.email.trim();
      if (email !== "") {
        const person = (await register.read()).find((other) => other.email?.toLowerCase() === email.toLowerCase());
        if (person) {
          setTaken({ person, as: !person.isActive ? "ended" : linked.has(person.id) ? "linked" : person.role === "GUARDIAN" ? "guardian" : "other" });
          return;
        }
      }
      const created = (await mutations.create.mutateAsync({
        role: "GUARDIAN",
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: email || null,
        phone: form.phone.trim() || null,
        sendInvitation: false,
      })) as { id: string };
      // Made and not yet linked is a state the search finds again, should the link fail.
      await links.link.mutateAsync({ guardianId: created.id, studentId: data.pupil.id });
      toast.success(t("linked", { name: `${form.firstName.trim()} ${form.lastName.trim()}` }));
      setForm(EMPTY);
      setTaken(null);
      setAdding(false);
    });

  const complete = form.firstName.trim() !== "" && form.lastName.trim() !== "";
  useLeaveGuard(writes("PERSONAL") && adding && Object.values(form).some((field) => field.trim() !== ""), t("leave"));

  const takenText = taken ? t(`taken.${taken.as}`, { name: fullName(taken.person), role: tRoles(taken.person.role) }) : null;
  const found = searching && register.data ? (matches.length === 0 ? t("noGuardianFound") : t("hits", { count: matches.length })) : "";

  return (
    <SectionCard id={SECTIONS.guardians} tabIndex={-1} className="scroll-mt-20" title={t("guardiansTitle")} description={tPeople("guardiansHint")}>
      {data.pupil.ofAge === true ? <p className="text-sm">{t("ofAge", { name: data.pupil.firstName })}</p> : null}
      {data.guardians.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tPeople("guardiansEmpty")}</p>
      ) : (
        <ul className="divide-y text-sm">
          {data.guardians.map((guardian) => (
            <li key={guardian.linkId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {fullName(guardian)}
                <span className="block text-muted-foreground">
                  {guardian.email ?? t("noAddress")}
                  {guardian.isActive ? null : ` · ${t("ended")}`}
                </span>
                {guardian.phone ? <GuardianPhone phone={guardian.phone} /> : null}
                {guardian.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : null}
              </span>
              {writes("PERSONAL") ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tPeople("unlinkGuardian", { name: fullName(guardian) })}
                  onClick={() => {
                    unlinked.current = false;
                    setUnlinking({ linkId: guardian.linkId, name: fullName(guardian) });
                  }}
                >
                  {tPeople("unlinkConfirm")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {writes("PERSONAL") ? (
        <div className="space-y-4">
          {/* In the page before there is anything to say, so that what comes into it is read out. */}
          <p role="status" className="sr-only">
            {takenText ?? found}
          </p>
          <SearchField id="pupil-guardian-search" label={t("searchGuardian")} autoComplete="off" value={query} onValueChange={setQuery} />
          {searching && register.isError ? <LoadError variant="inline" title={t("registerFailed")} /> : null}
          {searching && register.data ? (
            matches.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noGuardianFound")}</p>
            ) : (
              <ul className="divide-y text-sm" aria-label={t("searchResults")}>
                {matches.slice(0, SHOWN).map((person) => (
                  <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {fullName(person)}
                      <span className="block text-muted-foreground">{person.email ?? t("noAddress")}</span>
                    </span>
                    <Button variant="outline" size="sm" aria-disabled={busy || undefined} aria-label={t("linkName", { name: fullName(person) })} onClick={() => void link(person)}>
                      {tPeople("linkGuardian")}
                    </Button>
                  </li>
                ))}
                {matches.length > SHOWN ? <li className="py-2 text-muted-foreground">{t("moreMatches", { count: matches.length - SHOWN })}</li> : null}
              </ul>
            )
          ) : null}

          {adding ? (
            <form
              className="space-y-4 rounded-md border p-3"
              aria-label={t("newGuardian")}
              onSubmit={(event) => {
                event.preventDefault();
                if (complete) void create();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
                <FormField id="pupil-guardian-first" label={tPeople("firstName")}>
                  <Input autoFocus autoComplete="off" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
                </FormField>
                <FormField id="pupil-guardian-last" label={tPeople("lastName")}>
                  <Input autoComplete="off" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
                </FormField>
                <FormField id="pupil-guardian-email" label={tPeople("email")} optional hint={tPeople("emailOptionalHint")}>
                  <Input
                    type="email"
                    autoComplete="off"
                    value={form.email}
                    onChange={(e) => {
                      setForm({ ...form, email: e.target.value });
                      setTaken(null);
                    }}
                  />
                </FormField>
                <FormField id="pupil-guardian-phone" label={tPeople("phone")} optional>
                  <Input autoComplete="off" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </FormField>
              </div>
              {taken ? (
                <Notice
                  tone="warning"
                  role={null}
                  title={takenText}
                  action={
                    taken.as === "guardian" ? (
                      <Button type="button" variant="outline" size="sm" aria-disabled={busy || undefined} onClick={() => void link(taken.person)}>
                        {t("linkName", { name: fullName(taken.person) })}
                      </Button>
                    ) : taken.as === "ended" ? (
                      <Button asChild variant="outline" size="sm">
                        <Link href="/admin/people">{t("backToPeople")}</Link>
                      </Button>
                    ) : undefined
                  }
                />
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" aria-disabled={busy || undefined} disabled={!complete}>
                  {t("createGuardian")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setAdding(false);
                    setTaken(null);
                    setForm(EMPTY);
                    keepFocus(SECTIONS.guardians);
                  }}
                >
                  {tCommon("cancel")}
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="outline" onClick={() => setAdding(true)}>
              {t("newGuardian")}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("changedBy", { writers: writersOf("PERSONAL") })}</p>
      )}

      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(open) => !open && setUnlinking(null)}
        title={tPeople("unlinkTitle", { guardian: unlinking?.name ?? "" })}
        description={tPeople("unlinkBody", { guardian: unlinking?.name ?? "", pupil: data.pupil.firstName })}
        confirmLabel={tPeople("unlinkConfirm")}
        loading={busy}
        onConfirm={() =>
          void run(async () => {
            await links.unlink.mutateAsync(unlinking!.linkId);
            unlinked.current = true;
            setUnlinking(null);
          })
        }
        onCloseAutoFocus={(event) => {
          if (!unlinked.current) return;
          event.preventDefault();
          document.getElementById(SECTIONS.guardians)?.focus();
        }}
      />
    </SectionCard>
  );
}
