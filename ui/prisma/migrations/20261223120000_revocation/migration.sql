-- CreateTable
CREATE TABLE "Revocation" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

