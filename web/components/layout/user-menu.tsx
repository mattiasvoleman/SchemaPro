"use client";

import { useTranslations } from "next-intl";
import { LogOut } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { clearCrisisStorage } from "@/lib/crisis-storage";
import { useRouter } from "@/i18n/navigation";
import type { UserRole } from "@/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

interface UserMenuProps {
  userName: string;
  email: string;
  role: UserRole;
}

export function UserMenu({ userName, email, role }: UserMenuProps) {
  const t = useTranslations("common");
  const tRoles = useTranslations("roles");
  const router = useRouter();

  const initials = userName
    .split(" ")
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const signOut = async () => {
    const supabase = createClient();
    const { error } = await supabase.auth.signOut();
    // The roll call's lists and unsent marks belong to the person who was signed in (lib/crisis-storage.ts);
    // a sign-out that did not happen leaves them to the person who still is.
    if (!error) clearCrisisStorage();
    router.replace("/login");
    router.refresh();
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className="rounded-full outline-none ring-ring focus-visible:ring-2"
          aria-label={userName}
        >
          <Avatar>
            <AvatarFallback>{initials || "?"}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="text-sm font-medium">{userName}</div>
          <div className="break-words text-xs font-normal text-muted-foreground">{email}</div>
          <div className="mt-1 text-xs font-normal text-muted-foreground">
            {tRoles(role)}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-leaves="" onClick={signOut}>
          <LogOut />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
