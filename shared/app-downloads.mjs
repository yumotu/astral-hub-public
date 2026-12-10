import { newerVersion, resolvePlatformRelease } from './app-updates.mjs';

/** @param {Parameters<typeof resolvePlatformRelease>[1] | null} platform */
export function downloadableRelease(release, currentVersion, native, platform = null) {
  if (platform !== null) release = resolvePlatformRelease(release, platform);
  return !!release && (!native || newerVersion(release.version, currentVersion));
}
