CREATE TYPE "BookSource" AS ENUM ('UPLOAD', 'OPEN_LIBRARY');

ALTER TABLE "Book" ADD COLUMN "source" "BookSource" NOT NULL DEFAULT 'UPLOAD',
  ADD COLUMN "externalId" TEXT,
  ADD COLUMN "externalUrl" TEXT,
  ADD COLUMN "coverId" INTEGER,
  ADD COLUMN "isbn" TEXT,
  ADD COLUMN "firstPublishYear" INTEGER;

ALTER TABLE "Book" ALTER COLUMN "format" DROP NOT NULL,
  ALTER COLUMN "fileKey" DROP NOT NULL,
  ALTER COLUMN "sha256" DROP NOT NULL,
  ALTER COLUMN "sizeBytes" SET DEFAULT 0;

ALTER TABLE "Book" DROP CONSTRAINT "Book_size_check";
ALTER TABLE "Book" ADD CONSTRAINT "Book_size_check" CHECK (
  "coverBytes" >= 0 AND
  (("fileKey" IS NULL AND "sha256" IS NULL AND "format" IS NULL AND "sizeBytes" = 0) OR
   ("fileKey" IS NOT NULL AND "sha256" IS NOT NULL AND "format" IS NOT NULL AND "sizeBytes" > 0 AND "sizeBytes" <= 50000000))
);

CREATE UNIQUE INDEX "Book_ownerId_source_externalId_key" ON "Book"("ownerId", "source", "externalId");
