-- The box's own Google app, an admin's: sign-in, Gmail or both.
CREATE TABLE "GoogleApp" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'org',
    "clientId" TEXT NOT NULL,
    "clientSecretEnc" TEXT NOT NULL,
    "returnUrl" TEXT,
    "signIn" BOOLEAN NOT NULL DEFAULT true,
    "gmail" BOOLEAN NOT NULL DEFAULT true,
    "triedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);
