-- ops no longer drains strut before a restart, so there is no wait to set.
ALTER TABLE "OpsSettings" DROP COLUMN "drainMinutes";
