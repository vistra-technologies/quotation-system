-- Stage 40 Batch 1: extra-cost rows + unpriced lines
-- Add extraCharges column (array of {label, amount} rows; Q-D41, S40-D1)
ALTER TABLE "Quotation" ADD COLUMN "extraCharges" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Drop NOT NULL on stored totals (null while any line is unpriced, S40-D11, Q-D60)
ALTER TABLE "Quotation" ALTER COLUMN "subtotal" DROP NOT NULL;
ALTER TABLE "Quotation" ALTER COLUMN "grandTotal" DROP NOT NULL;

-- Data step: migrate transport / otherCharges into extraCharges rows (Q-D41, S40-D1)
-- Transport row first, Installation (0.00) second, then Other charges when non-zero.
UPDATE "Quotation" SET "extraCharges" =
  jsonb_build_array(
    jsonb_build_object('label', 'Transport',    'amount', to_char(round("transport"::numeric,    2), 'FM999999999990.00')),
    jsonb_build_object('label', 'Installation', 'amount', '0.00')
  )
  || CASE WHEN "otherCharges"::numeric <> 0
       THEN jsonb_build_array(jsonb_build_object('label', 'Other charges', 'amount', to_char(round("otherCharges"::numeric, 2), 'FM999999999990.00')))
       ELSE '[]'::jsonb END;

-- transport / otherCharges columns are kept but no longer read or written (S40-D3)
