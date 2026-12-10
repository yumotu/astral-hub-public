import { z } from 'zod';
export const updatePlatformSchema = z.enum(['mac-arm64', 'mac-x64', 'win-x64', 'android']);
const versionSchema = z.string().regex(/^\d+\.\d+\.\d+$/);
const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);

export const updateManifestSchema = z
  .object({
    version: versionSchema,
    commit: commitSchema,
    generatedAt: z.string().datetime(),
    notes: z.string().max(10000).default(''),
    assets: z
      .array(
        z
          .object({
            platform: updatePlatformSchema,
            version: versionSchema.optional(),
            commit: commitSchema.optional(),
            name: z
              .string()
              .regex(
                /^Astral-Hub-\d+\.\d+\.\d+-(?:mac-(?:arm64|x64)\.dmg|win-x64\.exe|android-debug\.apk)$/,
              ),
            bytes: z
              .number()
              .int()
              .positive()
              .max(512 * 1024 ** 2),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .min(1)
      .max(4),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (new Set(m.assets.map((a) => a.platform)).size !== m.assets.length)
      ctx.addIssue({ code: 'custom', message: '更新平台重复。' });
    for (const a of m.assets) {
      const suffix = {
        'mac-arm64': 'mac-arm64.dmg',
        'mac-x64': 'mac-x64.dmg',
        'win-x64': 'win-x64.exe',
        android: 'android-debug.apk',
      }[a.platform];
      const assetVersion = a.version ?? m.version;
      if (a.name !== `Astral-Hub-${assetVersion}-${suffix}`)
        ctx.addIssue({ code: 'custom', message: '安装包版本或平台不匹配。' });
    }
  });

/** @typedef {import('zod').infer<typeof updateManifestSchema>} UpdateManifest */

/**
 * @param {UpdateManifest | null} release
 * @param {UpdateManifest['assets'][number]['platform']} platform
 */
export function resolvePlatformRelease(release, platform) {
  const asset = release?.assets.find((item) => item.platform === platform);
  if (!release || !asset) return null;
  return {
    ...release,
    version: asset.version ?? release.version,
    commit: asset.commit ?? release.commit,
    assets: [asset],
  };
}

export function newerVersion(candidate, current) {
  if (!/^\d+\.\d+\.\d+$/.test(candidate) || !/^\d+\.\d+\.\d+$/.test(current)) return false;
  const a = candidate.split('.').map(Number),
    b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
