ALTER TABLE "User" ADD COLUMN "creemCustomerId" TEXT;
ALTER TABLE "User" ADD COLUMN "creemGenerationAccountId" TEXT;
ALTER TABLE "User" ADD COLUMN "creemLegacySynced" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "User_creemCustomerId_key" ON "User"("creemCustomerId");
CREATE UNIQUE INDEX "User_creemGenerationAccountId_key" ON "User"("creemGenerationAccountId");
