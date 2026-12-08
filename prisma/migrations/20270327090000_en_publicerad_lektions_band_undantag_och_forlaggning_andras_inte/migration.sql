-- En publicerad lektions band, undantag och förläggning är lika fasta som resten av raden (E6-2b del 3, g633 F8).
--
-- En ögonblicksbild är det som publicerades, och den enda ändring en rad tillåter är en utplåning: studentIds får bara tappa id:n och en lärare får bara bli null
-- (app.published_lessons_only_erase, 20261011090000). Allt annat jämförs rad mot rad. Tre kolumner tillkom efter funktionen och står inte i jämförelsen:
--
--   * "fromPlacement" (20270207090000): lektionen skrevs av en förläggning;
--   * "exemptFrom" (20270307090000): de regler lektionen står mot med flit;
--   * "splitOfId" (20270325090000): lektionen den delades från.
--
-- De skrivs tillbaka av ett kastat utkast och läses av publiceringen, och en UPDATE som radsäkerheten släpper igenom för en administratör kunde ändra dem utan att
-- något sa nej (g633 F8 för bandet; samma sak för de två andra, som var fördelade på hur det redan var). Ingen kod ändrar dem: det som ändras av en person är
-- studentIds, teacherId och coTeacherId, och det är det funktionen släpper igenom som förut.
--
-- Bara funktionskroppen byts (CREATE OR REPLACE bevarar ägare, SECURITY DEFINER, search_path och rättigheter, och triggern pekar på funktionen). Ingen tabell, kolumn,
-- trigger eller index rörs och inget lås tas på någon tabell: funktionen byts i migreringens egen transaktion och en samtidig skrivare ser antingen den gamla eller den nya.
-- Ingen rad läses eller skrivs, så migreringen tar lika lång tid i alla skolor.

CREATE OR REPLACE FUNCTION app.published_lessons_only_erase() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF NOT (NEW."studentIds" <@ OLD."studentIds")
     OR (NEW."teacherId" IS DISTINCT FROM OLD."teacherId" AND NEW."teacherId" IS NOT NULL)
     OR (NEW."coTeacherId" IS DISTINCT FROM OLD."coTeacherId" AND NEW."coTeacherId" IS NOT NULL)
     OR (ROW(NEW."id", NEW."schoolId", NEW."publicationId", NEW."academicYearId", NEW."masterLessonId",
             NEW."subjectId", NEW."studentGroupId", NEW."roomId", NEW."dayOfWeek", NEW."startTime",
             NEW."endTime", NEW."isLocked", NEW."isGenerated", NEW."isParked", NEW."fromPlacement",
             NEW."exemptFrom", NEW."splitOfId", NEW."recurrence", NEW."startDate", NEW."endDate", NEW."extraGroupIds")
         IS DISTINCT FROM
         ROW(OLD."id", OLD."schoolId", OLD."publicationId", OLD."academicYearId", OLD."masterLessonId",
             OLD."subjectId", OLD."studentGroupId", OLD."roomId", OLD."dayOfWeek", OLD."startTime",
             OLD."endTime", OLD."isLocked", OLD."isGenerated", OLD."isParked", OLD."fromPlacement",
             OLD."exemptFrom", OLD."splitOfId", OLD."recurrence", OLD."startDate", OLD."endDate", OLD."extraGroupIds")) THEN
    RAISE EXCEPTION 'PUBLISHED_LESSON_IS_FIXED: en publicerad lektion ändras inte, den kan bara rensas på en person'
      USING ERRCODE = 'PB409',
            DETAIL  = format('publishedLessonId=%s', OLD."id");
  END IF;
  RETURN NEW;
END
$$;
