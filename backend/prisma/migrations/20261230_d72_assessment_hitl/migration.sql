BEGIN;

-- CreateEnum
CREATE TYPE "AiAssessmentStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'NEEDS_REVIEW', 'APPROVED');

-- CreateTable
CREATE TABLE "ai_assessment_jobs" (
    "session_id" UUID NOT NULL,
    "status" "AiAssessmentStatus" NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "lease_expires_at" TIMESTAMP(3),
    "next_retry_at" TIMESTAMP(3),
    "last_error_code" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_assessment_jobs_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "hitl_reviews" (
    "session_id" UUID NOT NULL,
    "lecturer_id" UUID NOT NULL,
    "review_status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "draft" JSONB NOT NULL DEFAULT '{"comment":"","override_reason":""}',
    "independent_draft" JSONB,
    "review_reason" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "approved_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hitl_reviews_pkey" PRIMARY KEY ("session_id")
);

-- CreateIndex
CREATE INDEX "ai_assessment_jobs_status_lease_expires_at_idx" ON "ai_assessment_jobs"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "ai_assessment_jobs_status_next_retry_at_idx" ON "ai_assessment_jobs"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "hitl_reviews_lecturer_id_review_status_idx" ON "hitl_reviews"("lecturer_id", "review_status");

-- AddForeignKey
ALTER TABLE "ai_assessment_jobs" ADD CONSTRAINT "ai_assessment_jobs_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hitl_reviews" ADD CONSTRAINT "hitl_reviews_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "defense_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hitl_reviews" ADD CONSTRAINT "hitl_reviews_lecturer_id_fkey" FOREIGN KEY ("lecturer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ai_assessment_jobs"
    ADD CONSTRAINT "ai_job_attempt_check" CHECK (
        ("status" = 'PENDING' AND "attempt" = 0) OR
        ("status" <> 'PENDING' AND "attempt" > 0)
    ),
    ADD CONSTRAINT "ai_job_lease_check" CHECK (
        ("status" = 'RUNNING') = ("lease_expires_at" IS NOT NULL)
    ),
    ADD CONSTRAINT "ai_job_retry_check" CHECK (
        "next_retry_at" IS NULL OR "status" = 'FAILED'
    );

ALTER TABLE "hitl_reviews"
    ADD CONSTRAINT "hitl_review_revision_check" CHECK ("revision" > 0),
    ADD CONSTRAINT "hitl_review_approval_check" CHECK (
        ("review_status" = 'APPROVED') = ("approved_at" IS NOT NULL)
    ),
    ADD CONSTRAINT "hitl_review_reason_check" CHECK (
        "review_reason" IS NULL OR "review_status" = 'NEEDS_REVIEW'
    );

COMMIT;
