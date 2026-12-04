-- Stage 40 Batch 4: Project.extraItems and extraItemsUpdatedAt (additive migration)
ALTER TABLE "Project"
  ADD COLUMN "extraItems"           JSONB         NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN "extraItemsUpdatedAt"  TIMESTAMPTZ   NULL;
