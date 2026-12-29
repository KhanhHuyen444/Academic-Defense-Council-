-- Non-destructive migration for D3.2.3:
-- 1) Add nullable answer_assessment on defense_turns (M1_ADEQUATE..M5_CONTRADICTORY; MOCK stays NULL)
-- 2) Allow nullable session_id on technical_logs and add attempt, strategy, request_session_id, result_used

ALTER TABLE "defense_turns"
    ADD COLUMN IF NOT EXISTS "answer_assessment" TEXT;

ALTER TABLE "technical_logs"
    ALTER COLUMN "session_id" DROP NOT NULL;

ALTER TABLE "technical_logs"
    ADD COLUMN IF NOT EXISTS "request_session_id" UUID,
    ADD COLUMN IF NOT EXISTS "attempt" INTEGER,
    ADD COLUMN IF NOT EXISTS "strategy" TEXT,
    ADD COLUMN IF NOT EXISTS "result_used" BOOLEAN;
