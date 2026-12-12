import { globToRegExp } from './install/paths';
import { workshopDate, WorkshopItemInfo } from './install/steamcmd';
import type { ReleaseWithAssets } from './github';

/**
 * Is what the user installed still the latest? Which comparison is right depends on the
 * mod: a release tag for ordinary mods, the installer file itself for mods whose
 * installer updates the mod (the tag may change without the installer changing).
 * Files downloaded from the Steam Workshop without Steam are compared by the date Steam
 * last updated each item, from `workshopNow` (null when Steam could not be asked).
 */
export function computeStatus(
  record: InstallRecord,
  manifest: ModManifest,
  latest: ReleaseWithAssets | null,
  workshopNow?: Map<string, WorkshopItemInfo> | null,
): { status: UpdateStatus; latestVersion?: string } {
  if (record.workshop && record.workshop.length > 0) {
    const now = record.workshop.map((w) => ({ had: w.updated, item: workshopNow?.get(w.itemId) }));
    if (now.some((n) => !n.item)) return { status: 'unknown' };
    const latestVersion = workshopDate(Math.max(...now.map((n) => n.item?.updated ?? 0)));
    return { status: now.some((n) => (n.item?.updated ?? 0) > n.had) ? 'update-available' : 'up-to-date', latestVersion };
  }
  if (!latest) return { status: 'unknown' };
  const latestVersion = latest.info.version;
  const u = manifest.updates;

  if (u.strategy === 'release-tag') {
    return { status: record.tag === latest.info.tag ? 'up-to-date' : 'update-available', latestVersion };
  }
  if (u.strategy === 'asset-changed' && u.asset) {
    const re = globToRegExp(u.asset);
    const asset = latest.assets.find((a) => re.test(a.name));
    if (!asset) return { status: 'unknown' };
    if (asset.digest && record.assetHash) {
      return { status: asset.digest.toLowerCase() === `sha256:${record.assetHash}` ? 'up-to-date' : 'update-available', latestVersion };
    }
    if (asset.updatedAt && record.assetUpdatedAt) {
      return { status: asset.updatedAt === record.assetUpdatedAt ? 'up-to-date' : 'update-available', latestVersion };
    }
  }
  return { status: 'unknown' };
}

/** Every Workshop item the records were downloaded from, so Steam can be asked about all of them at once. */
export const workshopItemIds = (records: InstallRecord[]): string[] => [...new Set(records.flatMap((r) => (r.workshop ?? []).map((w) => w.itemId)))];
