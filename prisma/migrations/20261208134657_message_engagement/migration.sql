-- AlterTable
ALTER TABLE "message" ADD COLUMN     "first_clicked_at" TIMESTAMPTZ(3),
ADD COLUMN     "first_opened_at" TIMESTAMPTZ(3);
