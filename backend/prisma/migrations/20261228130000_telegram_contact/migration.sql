-- CreateTable
CREATE TABLE "TelegramContact" (
    "chatId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramContact_pkey" PRIMARY KEY ("chatId")
);

-- CreateIndex
CREATE INDEX "TelegramContact_phone_idx" ON "TelegramContact"("phone");

