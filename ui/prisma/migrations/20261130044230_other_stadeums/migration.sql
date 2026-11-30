-- CreateTable
CREATE TABLE "PeerLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "origin" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "strutUrl" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "tokenExp" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renewedAt" DATETIME
);

-- CreateTable
CREATE TABLE "PeerGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientOrigin" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "everyone" BOOLEAN NOT NULL DEFAULT false,
    "codeHash" TEXT,
    "codeExp" DATETIME,
    "codeChallenge" TEXT,
    "refreshHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renewedAt" DATETIME,
    CONSTRAINT "PeerGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PeerLink_origin_key" ON "PeerLink"("origin");

-- CreateIndex
CREATE UNIQUE INDEX "PeerLink_peerId_key" ON "PeerLink"("peerId");

-- CreateIndex
CREATE UNIQUE INDEX "PeerGrant_codeHash_key" ON "PeerGrant"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "PeerGrant_refreshHash_key" ON "PeerGrant"("refreshHash");

-- CreateIndex
CREATE INDEX "PeerGrant_userId_idx" ON "PeerGrant"("userId");
