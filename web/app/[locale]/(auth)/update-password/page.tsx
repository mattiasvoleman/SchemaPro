import { getLocale, getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/paths";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { labelClassName } from "@/components/ui/label-style";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { UpdatePasswordForm } from "./update-password-form";

/** Server-rendered; only <UpdatePasswordForm> hydrates. See login/page.tsx. */
export default async function UpdatePasswordPage() {
  const locale = await getLocale();
  const t = await getTranslations("auth");
  const tCommon = await getTranslations("common");

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {/* The page's one heading; the h1 takes the title's look. */}
          <h1>{t("updatePasswordTitle")}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <UpdatePasswordForm
          home={localePath(locale, "/")}
          loginPath={localePath(locale, "/login")}
          forgotPath={localePath(locale, "/forgot-password")}
          submitClassName={cn(buttonVariants({ className: "w-full" }))}
          labels={{
            updatePassword: t("updatePassword"),
            failed: tCommon("error"),
            linkNeedsSchoolAccount: t("linkNeedsSchoolAccount"),
            linkOld: t("linkOld"),
            linkSpent: t("linkSpent"),
            otherBrowser: t("linkOtherBrowser"),
            noLink: t("noPasswordLink"),
            forgotPassword: t("forgotPassword"),
            passwordFor: t.raw("passwordFor") as string,
            notRedeemed: t("passwordNotRedeemed"),
            notReached: t("passwordNotReached"),
            confirm: t.raw("passwordConfirm") as string,
            confirmOther: t.raw("passwordConfirmOther") as string,
            confirmUnnamed: t.raw("passwordConfirmUnnamed") as string,
            weak: t("passwordWeak"),
            characters: t("passwordCharacters"),
            tooLong: t("passwordTooLong"),
            same: t("passwordSame"),
            notSaved: t("passwordNotSaved"),
            saved: t("passwordUpdated"),
            signIn: t("signIn"),
          }}
        >
          <div className="space-y-2">
            <label htmlFor="password" className={labelClassName}>
              {t("newPassword")}
            </label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
            />
          </div>
        </UpdatePasswordForm>
        <div className="mt-4 text-center">
          {/* An ordinary link: next/link takes the form away with no `pagehide`, and the link's session would stay live. */}
          <a href={localePath(locale, "/login")} className="text-sm text-primary underline-offset-4 hover:underline">
            {t("backToSignIn")}
          </a>
        </div>
      </CardContent>
    </Card>
  );
}
