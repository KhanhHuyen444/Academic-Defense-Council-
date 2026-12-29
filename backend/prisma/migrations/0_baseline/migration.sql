-- Baseline migration reflecting the exact pre-D3.2.3 business schema in PostgreSQL
-- (6 business tables, 5 enums, TEXT IDs, PK/FK/Unique indexes).
-- Does not manage document_chunks or pgvector extension.

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('STUDENT', 'LECTURER');

-- CreateEnum
CREATE TYPE "ExperimentCondition" AS ENUM ('A', 'B', 'C');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADED', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'FAILED_SYSTEM');

-- CreateEnum
CREATE TYPE "ScorerType" AS ENUM ('AI_PRE_HITL', 'LECTURER_INDEPENDENT', 'FINAL_POST_HITL');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "student_code" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'STUDENT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_path" TEXT NOT NULL,
    "total_pages" INTEGER,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADED',
    "domain_context" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "defense_sessions" (
    "id" TEXT NOT NULL,
    "thesis_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "condition" "ExperimentCondition" NOT NULL DEFAULT 'C',
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "shared_state" JSONB,
    "independent_locked" BOOLEAN NOT NULL DEFAULT false,
    "hitl_approved" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "defense_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "defense_turns" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "turn_index" INTEGER NOT NULL,
    "agent_role" TEXT NOT NULL,
    "strategy" TEXT NOT NULL,
    "raw_ai_question" TEXT NOT NULL,
    "student_answer" TEXT,
    "input_mode" TEXT NOT NULL DEFAULT 'CHAT',
    "evidence_chunks" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "defense_turns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessments" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "scorer_type" "ScorerType" NOT NULL,
    "rater_id" TEXT,
    "dimensions_json" JSONB NOT NULL,
    "overall_feedback" TEXT,
    "override_reason" TEXT,
    "model_version" TEXT,
    "is_locked" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "technical_logs" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "call_id" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "turn_index" INTEGER,
    "agent_role" TEXT,
    "model_name" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "latency_ms" INTEGER,
    "call_status" TEXT NOT NULL DEFAULT 'SUCCESS',
    "error_type" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "technical_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "defense_turns_session_id_turn_index_key" ON "defense_turns"("session_id", "turn_index");

-- CreateIndex
CREATE UNIQUE INDEX "assessments_session_id_scorer_type_key" ON "assessments"("session_id", "scorer_type");

-- CreateIndex
CREATE UNIQUE INDEX "technical_logs_call_id_key" ON "technical_logs"("call_id");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "defense_sessions" ADD CONSTRAINT "defense_sessions_thesis_id_fkey" FOREIGN KEY ("thesis_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "defense_sessions" ADD CONSTRAINT "defense_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "defense_turns" ADD CONSTRAINT "defense_turns_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_rater_id_fkey" FOREIGN KEY ("rater_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "technical_logs" ADD CONSTRAINT "technical_logs_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
