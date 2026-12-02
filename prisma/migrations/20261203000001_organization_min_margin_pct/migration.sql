-- Stage 39 (Q-D39, S39-D1): minimum margin setting, nullable, no default, no backfill.
ALTER TABLE "Organization" ADD COLUMN "minMarginPct" DECIMAL(5,2);
