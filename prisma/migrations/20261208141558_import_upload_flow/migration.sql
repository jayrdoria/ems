-- AlterEnum (own migration: a new enum value must be committed before it can be used as a default)
ALTER TYPE "ImportStatus" ADD VALUE 'UPLOADED' BEFORE 'PENDING';
