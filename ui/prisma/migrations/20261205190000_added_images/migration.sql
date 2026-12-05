-- Images an admin adds on the Updates page, which ops runs beside strut.
CREATE TABLE "AddedImage" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "image" TEXT NOT NULL,
    "envEnc" TEXT NOT NULL,
    "chromium" BOOLEAN NOT NULL DEFAULT false,
    "keep" TEXT,
    "cpus" REAL,
    "memoryGb" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
