import { useLocale, useTranslations } from "next-intl";
import { localePath } from "@/i18n/paths";
import { handbookPath } from "@/lib/handbook";

/** A link from a card to the section of the administrator's handbook its text names, in a tab of its own so the card stays where it is. */
export function HandbookSectionLink({ section }: { section: { anchor: string; number: string } }) {
  const locale = useLocale();
  const t = useTranslations("handbook");
  return (
    <a href={localePath(locale, handbookPath("anvandare", section.anchor))} target="_blank" rel="noopener" className="underline underline-offset-2">
      {t("openSection", { section: section.number })}
    </a>
  );
}
