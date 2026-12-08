-- Which installed package asked for an added image (strut's requires.images). Null: added by hand on Updates.
ALTER TABLE "AddedImage" ADD COLUMN "package" TEXT;
