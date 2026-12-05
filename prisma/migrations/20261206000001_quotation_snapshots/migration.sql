-- Stage 41 Batch 3 (L8, Q-D76, S41-4): the history table, the timestamptz drift fix and two indexes. Additive and data-safe.

-- Project.extraItemsUpdatedAt was created as TIMESTAMPTZ (microseconds) by 20261204000001 while the schema said
-- DateTime (timestamp(3)); the schema now says @db.Timestamptz(3). timestamptz to timestamptz keeps the instant;
-- values are written from JS Dates (milliseconds), so the precision cut loses nothing.
ALTER TABLE "Project" ALTER COLUMN "extraItemsUpdatedAt" SET DATA TYPE TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "QuotationSnapshot" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "quotationNumber" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT,
    "createdByName" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "grandTotal" DECIMAL(65,30) NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "contentHash" TEXT NOT NULL,
    "body" JSONB NOT NULL,

    CONSTRAINT "QuotationSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuotationSnapshot_organizationId_quotationId_createdAt_idx" ON "QuotationSnapshot"("organizationId", "quotationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "QuotationSnapshot_quotationId_revision_key" ON "QuotationSnapshot"("quotationId", "revision");

-- CreateIndex
CREATE INDEX "Project_organizationId_inquiryId_idx" ON "Project"("organizationId", "inquiryId");

-- CreateIndex
CREATE INDEX "Selection_organizationId_projectId_idx" ON "Selection"("organizationId", "projectId");

-- AddForeignKey
ALTER TABLE "QuotationSnapshot" ADD CONSTRAINT "QuotationSnapshot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationSnapshot" ADD CONSTRAINT "QuotationSnapshot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationSnapshot" ADD CONSTRAINT "QuotationSnapshot_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
