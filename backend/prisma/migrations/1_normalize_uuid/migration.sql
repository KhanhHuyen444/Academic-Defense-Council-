-- Normalize all 14 business table ID columns from TEXT to UUID atomically.
-- Preserves all data, PKs, Unique indexes, and exact FK ON DELETE / ON UPDATE rules.
-- Does not modify document_chunks or pgvector extension.

BEGIN;

-- 1) Drop the 7 foreign keys referencing TEXT ID columns
ALTER TABLE "documents" DROP CONSTRAINT "documents_user_id_fkey";
ALTER TABLE "defense_sessions" DROP CONSTRAINT "defense_sessions_thesis_id_fkey";
ALTER TABLE "defense_sessions" DROP CONSTRAINT "defense_sessions_user_id_fkey";
ALTER TABLE "defense_turns" DROP CONSTRAINT "defense_turns_session_id_fkey";
ALTER TABLE "assessments" DROP CONSTRAINT "assessments_session_id_fkey";
ALTER TABLE "assessments" DROP CONSTRAINT "assessments_rater_id_fkey";
ALTER TABLE "technical_logs" DROP CONSTRAINT "technical_logs_session_id_fkey";

-- 2) Convert all 14 TEXT ID columns to UUID
ALTER TABLE "users"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid;

ALTER TABLE "documents"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid,
    ALTER COLUMN "user_id" TYPE UUID USING "user_id"::uuid;

ALTER TABLE "defense_sessions"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid,
    ALTER COLUMN "thesis_id" TYPE UUID USING "thesis_id"::uuid,
    ALTER COLUMN "user_id" TYPE UUID USING "user_id"::uuid;

ALTER TABLE "defense_turns"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid,
    ALTER COLUMN "session_id" TYPE UUID USING "session_id"::uuid;

ALTER TABLE "assessments"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid,
    ALTER COLUMN "session_id" TYPE UUID USING "session_id"::uuid,
    ALTER COLUMN "rater_id" TYPE UUID USING "rater_id"::uuid;

ALTER TABLE "technical_logs"
    ALTER COLUMN "id" TYPE UUID USING "id"::uuid,
    ALTER COLUMN "session_id" TYPE UUID USING "session_id"::uuid,
    ALTER COLUMN "call_id" TYPE UUID USING "call_id"::uuid;

-- 3) Restore all 7 foreign keys with original ON DELETE / ON UPDATE rules
ALTER TABLE "documents"
    ADD CONSTRAINT "documents_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "defense_sessions"
    ADD CONSTRAINT "defense_sessions_thesis_id_fkey"
    FOREIGN KEY ("thesis_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "defense_sessions"
    ADD CONSTRAINT "defense_sessions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "defense_turns"
    ADD CONSTRAINT "defense_turns_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "assessments"
    ADD CONSTRAINT "assessments_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "assessments"
    ADD CONSTRAINT "assessments_rater_id_fkey"
    FOREIGN KEY ("rater_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "technical_logs"
    ADD CONSTRAINT "technical_logs_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
