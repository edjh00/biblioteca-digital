CREATE TYPE "BookFormat" AS ENUM ('PDF', 'EPUB');
CREATE TYPE "ReadingStatus" AS ENUM ('PENDING', 'READING', 'FINISHED');

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "quotaBytes" BIGINT NOT NULL DEFAULT 1000000000,
  "usedBytes" BIGINT NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "User_storage_check" CHECK ("usedBytes" >= 0 AND "usedBytes" <= "quotaBytes")
);
CREATE TABLE "Session" (
  "tokenHash" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Session_pkey" PRIMARY KEY ("tokenHash")
);
CREATE TABLE "Book" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "author" TEXT NOT NULL DEFAULT '',
  "format" "BookFormat" NOT NULL,
  "status" "ReadingStatus" NOT NULL DEFAULT 'PENDING',
  "fileKey" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "sizeBytes" BIGINT NOT NULL,
  "coverKey" TEXT,
  "coverBytes" BIGINT NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Book_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Book_size_check" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 50000000 AND "coverBytes" >= 0)
);
CREATE TABLE "ReadingProgress" (
  "bookId" TEXT NOT NULL,
  "position" JSONB NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReadingProgress_pkey" PRIMARY KEY ("bookId")
);
CREATE TABLE "Bookmark" (
  "id" TEXT NOT NULL,
  "bookId" TEXT NOT NULL,
  "position" JSONB NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Bookmark_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "Session_userId_idx" ON "Session"("userId");
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");
CREATE UNIQUE INDEX "Book_fileKey_key" ON "Book"("fileKey");
CREATE UNIQUE INDEX "Book_ownerId_sha256_key" ON "Book"("ownerId", "sha256");
CREATE INDEX "Book_ownerId_createdAt_idx" ON "Book"("ownerId", "createdAt");
CREATE INDEX "Bookmark_bookId_idx" ON "Bookmark"("bookId");
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Book" ADD CONSTRAINT "Book_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReadingProgress" ADD CONSTRAINT "ReadingProgress_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
