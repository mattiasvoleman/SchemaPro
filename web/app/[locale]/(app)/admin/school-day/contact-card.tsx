"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useProfile, useReadOnly } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { FormField, FormProblems } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { profileWrites } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { contactForm, contactOf, contactProblems, type SchoolContact, type SchoolContactField, type SchoolContactForm } from "@/lib/school-contact";
import { useSaveSchoolContact, useSchoolContact } from "@/lib/school-contact-queries";

/**
 * Skolans telefon och e-post: what "Kontakta skolan" points at. Every administrator reads it, one with Drift (the expedition
 * among them) writes it. All three may be empty: a field the school leaves empty is not shown to anybody.
 */
export function ContactCard() {
  const t = useTranslations("schoolContact");
  const contact = useSchoolContact();
  return (
    <SectionCard id="school-contact" title={t("title")} description={t("description")} className="print:hidden">
      {contact.isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-10 w-full" />
        </div>
      ) : contact.isError || !contact.data ? (
        <LoadError variant="inline" title={t("loadFailed")} hint={t("loadFailedHint")} />
      ) : (
        <ContactForm saved={contact.data} />
      )}
    </SectionCard>
  );
}

const FIELDS: Array<{ name: SchoolContactField; type: "tel" | "email"; max: number }> = [
  { name: "absencePhone", type: "tel", max: 30 },
  { name: "phone", type: "tel", max: 30 },
  { name: "email", type: "email", max: 254 },
];

function ContactForm({ saved }: { saved: SchoolContact }) {
  const t = useTranslations("schoolContact");
  const tCommon = useTranslations("common");
  const readOnly = useReadOnly();
  const me = useProfile().profile;
  const writes = profileWrites(me?.adminProfile === undefined ? "FULL" : me.adminProfile, "DRIFT") && !readOnly;
  const save = useSaveSchoolContact();
  // null until something is typed: the form is then what is saved, also after another tab's save.
  const [draft, setDraft] = useState<SchoolContactForm | null>(null);
  const [wrong, setWrong] = useState<SchoolContactField[]>([]);
  const form = draft ?? contactForm(saved);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const problems = contactProblems(form);
    setWrong(problems);
    if (problems.length > 0) {
      document.getElementById(`school-contact-${problems[0]}`)?.focus();
      return;
    }
    save.mutate(contactOf(form), {
      onSuccess: () => {
        setDraft(null);
        toast.success(t("saved"));
      },
      onError: (error) => toast.error(apiErrorText(error, tCommon)),
    });
  };

  return (
    <form noValidate onSubmit={submit} className="space-y-4">
      <FormProblems error={save.error} className="grid gap-4 sm:grid-cols-3">
        {FIELDS.map(({ name, type, max }) => (
          <FormField
            key={name}
            id={`school-contact-${name}`}
            label={t(name)}
            optional
            field={name}
            hint={name === "absencePhone" ? t("absencePhoneHint") : undefined}
            error={wrong.includes(name) ? t(type === "tel" ? "wrongPhone" : "wrongEmail") : undefined}
          >
            <Input
              type={type}
              value={form[name]}
              maxLength={max}
              autoComplete="off"
              readOnly={!writes}
              onChange={(event) => {
                setDraft({ ...form, [name]: event.target.value });
                setWrong((fields) => fields.filter((field) => field !== name));
              }}
            />
          </FormField>
        ))}
      </FormProblems>
      {writes ? (
        <Button type="submit" size="sm" disabled={draft === null || save.isPending} data-writes="DRIFT">
          {t("save")}
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
      )}
    </form>
  );
}
