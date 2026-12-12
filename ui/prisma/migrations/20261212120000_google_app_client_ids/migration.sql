-- Other clients of the box's own Google project whose sign-ins link an app (lib/app-link.ts).
ALTER TABLE "GoogleApp" ADD COLUMN "appClientIds" TEXT NOT NULL DEFAULT '';
