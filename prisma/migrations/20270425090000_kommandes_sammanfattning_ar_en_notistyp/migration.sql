-- Kommande's daily summary (U1, PR 5): the notice type, alone, since a new enum value cannot be used in the transaction that adds it.
-- 20270425100000 writes notices of it. ALTER TYPE ... ADD VALUE locks no table.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'COMING_DIGEST';
