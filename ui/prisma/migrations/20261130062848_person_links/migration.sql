-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PeerLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "origin" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "strutUrl" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "tokenExp" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renewedAt" DATETIME,
    CONSTRAINT "PeerLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PeerLink" ("createdAt", "id", "name", "origin", "peerId", "refreshTokenEnc", "renewedAt", "strutUrl", "tokenExp") SELECT "createdAt", "id", "name", "origin", "peerId", "refreshTokenEnc", "renewedAt", "strutUrl", "tokenExp" FROM "PeerLink";
DROP TABLE "PeerLink";
ALTER TABLE "new_PeerLink" RENAME TO "PeerLink";
CREATE INDEX "PeerLink_peerId_idx" ON "PeerLink"("peerId");
CREATE UNIQUE INDEX "PeerLink_origin_userId_key" ON "PeerLink"("origin", "userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
