-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "telegramChatId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Customer_telegramChatId_key" ON "Customer"("telegramChatId");

