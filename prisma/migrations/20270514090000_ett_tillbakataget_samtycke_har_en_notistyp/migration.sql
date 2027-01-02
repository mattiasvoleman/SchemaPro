-- Notistypen för ett samtycke som tas tillbaka ur appen (20270514091000): den som gjorde listan får veta
-- det i Rastra. Egen fil, eftersom ett nytt enumvärde inte får användas i samma transaktion som lägger till det.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CONSENT_WITHDRAWN';
