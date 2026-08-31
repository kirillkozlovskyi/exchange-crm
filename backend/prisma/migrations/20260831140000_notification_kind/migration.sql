-- Вид сповіщення: щоб клієнт міг показати одні як тост, а інші (зміна курсу)
-- лише в журналі — банер про курс уже виводиться окремо, і дубль тостом
-- перетворював би сигнал на шум. NULL — історичні записи (загальні).
ALTER TABLE "Notification" ADD COLUMN "kind" TEXT;
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt" DESC);
