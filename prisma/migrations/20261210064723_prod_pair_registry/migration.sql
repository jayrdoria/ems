-- CreateEnum
CREATE TYPE "PauseKind" AS ENUM ('MANUAL', 'REPUTATION', 'UNREACHABLE');

-- AlterTable
ALTER TABLE "sending_domain" ADD COLUMN     "dkim_public_key" TEXT;

-- AlterTable
ALTER TABLE "sending_pair" ADD COLUMN     "pause_kind" "PauseKind";
