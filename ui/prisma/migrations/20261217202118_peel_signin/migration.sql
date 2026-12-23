-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Invite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT,
    "peelPubkey" TEXT,
    "role" TEXT NOT NULL DEFAULT 'member',
    "invitedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" DATETIME,
    CONSTRAINT "Invite_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Invite" ("acceptedAt", "createdAt", "email", "id", "invitedById", "role") SELECT "acceptedAt", "createdAt", "email", "id", "invitedById", "role" FROM "Invite";
DROP TABLE "Invite";
ALTER TABLE "new_Invite" RENAME TO "Invite";
CREATE UNIQUE INDEX "Invite_email_key" ON "Invite"("email");
CREATE UNIQUE INDEX "Invite_peelPubkey_key" ON "Invite"("peelPubkey");
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT,
    "peelPubkey" TEXT,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'member',
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME,
    "spendLimitUsd" REAL,
    "passwordHash" TEXT
);
INSERT INTO "new_User" ("actor", "createdAt", "email", "id", "lastSeenAt", "name", "passwordHash", "role", "spendLimitUsd") SELECT "actor", "createdAt", "email", "id", "lastSeenAt", "name", "passwordHash", "role", "spendLimitUsd" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_peelPubkey_key" ON "User"("peelPubkey");
CREATE UNIQUE INDEX "User_actor_key" ON "User"("actor");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
