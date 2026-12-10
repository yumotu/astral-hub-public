import { readFile, mkdir, copyFile, rename, writeFile, lstat, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  updateManifestSchema,
  updatePlatformSchema,
  newerVersion,
} from '../shared/app-updates.mjs';
import { trustedMacDistribution } from '../shared/macos-verification.mjs';
import {
  androidVerification,
  requiresAndroidVerification,
} from '../shared/android-release-verification.mjs';
const suffixes = {
  'mac-arm64': 'mac-arm64.dmg',
  'mac-x64': 'mac-x64.dmg',
  'win-x64': 'win-x64.exe',
  android: 'android-debug.apk',
};
const nativeJobs = {
  'mac-arm64': 'desktop-macOS',
  'mac-x64': 'desktop-macOS',
  'win-x64': 'desktop-Windows',
  android: 'android',
};

async function readCurrentManifest(path) {
  const raw = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return raw === null ? null : updateManifestSchema.parse(JSON.parse(raw));
}

export async function publishUpdates(
  from,
  to,
  { platforms, merge = platforms !== undefined } = {},
) {
  const selected = new Set(platforms ?? updatePlatformSchema.options);
  if (selected.size === 0 || [...selected].some((p) => !updatePlatformSchema.safeParse(p).success))
    throw new Error('请选择有效的更新平台。');
  if (!merge && selected.size !== updatePlatformSchema.options.length)
    throw new Error('部分平台发布必须合并现有更新清单。');
  const info = JSON.parse(await readFile(join(from, 'build-info.json'), 'utf8'));
  if (typeof info.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(info.version))
    throw new Error('安装版本格式不正确。');
  const modern = info.version === '0.8.0' || newerVersion(info.version, '0.8.0');
  const hasMac = selected.has('mac-arm64') || selected.has('mac-x64');
  const hasWindows = selected.has('win-x64');
  const hasAndroid = selected.has('android');
  const signedMac = hasMac && trustedMacDistribution(info.macosVerification);
  const verifyAndroid = hasAndroid && requiresAndroidVerification(info.version);
  const requiredJobs = [
    'web-and-tests',
    ...[...selected].map((platform) => nativeJobs[platform]),
    ...(modern ? ['pi-runtime'] : []),
    ...(verifyAndroid ? ['source-audit', 'android-sign'] : []),
    ...(info.version === '0.8.3' || newerVersion(info.version, '0.8.3')
      ? [
          'computer-runtime-linux',
          ...(hasMac ? ['computer-runtime-macOS'] : []),
          ...(hasWindows ? ['computer-runtime-Windows'] : []),
        ]
      : []),
  ];
  if (!requiredJobs.every((j) => info.verifiedJobs?.includes(j)))
    throw new Error('仅发布通过全部原生 CI 的安装包。');
  const sums = new Map(
    (await readFile(join(from, 'SHA256SUMS.txt'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => {
        const [sha256, name] = line.split(/\s+/);
        return [name, sha256];
      }),
  );
  const release = {
    version: info.version,
    commit: info.commit,
    generatedAt: new Date().toISOString(),
    notes:
      (info.releaseName && info.releaseName !== info.version
        ? `${info.releaseName}（安装版本 ${info.version}）。`
        : '') +
      (selected.size < updatePlatformSchema.options.length
        ? `本次发布平台：${[...selected].join('、')}。已通过所选平台的原生构建和安装包校验。`
        : modern
          ? '已通过网页、macOS、Windows、Android 原生构建和 Pi 容器检查；' +
            (signedMac
              ? 'macOS 已验证 Developer ID、公证票据和 Gatekeeper，'
              : 'macOS 未确认 Apple 正式签名／公证，') +
            'Android 使用调试签名。'
          : '已通过网页、macOS、Windows、Android 原生构建；桌面未签名，Android 使用调试签名。'),
  };
  await mkdir(to, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(to, '.publish-'));
  try {
    const assets = [];
    for (const [platform, suffix] of Object.entries(suffixes)) {
      if (!selected.has(platform)) continue;
      const name = `Astral-Hub-${release.version}-${suffix}`;
      const path = join(stage, name);
      await copyFile(join(from, name), path);
      const content = await readFile(path);
      const sha256 = createHash('sha256').update(content).digest('hex');
      if (sums.get(name) !== sha256) throw new Error('安装包校验失败：' + name);
      assets.push({ name, platform, bytes: content.length, sha256 });
    }
    if (verifyAndroid) androidVerification(info.androidVerification, { ...release, files: assets });
    const incoming = updateManifestSchema.parse({ ...release, assets });
    const manifestPath = join(to, 'manifest.json');
    const lock = join(to, '.publish-lock');
    await mkdir(lock, { mode: 0o700 });
    try {
      const current = merge ? await readCurrentManifest(manifestPath) : null;
      const retained = current
        ? current.assets
            .filter((asset) => !selected.has(asset.platform))
            .map((asset) => ({
              ...asset,
              version: asset.version ?? current.version,
              commit: asset.commit ?? current.commit,
            }))
        : [];
      if (
        current &&
        assets.some((asset) =>
          current.assets.some(
            (prior) => prior.name === asset.name && prior.sha256 !== asset.sha256,
          ),
        )
      )
        throw new Error('增量发布不能替换当前版本中同名但内容不同的安装包，请使用新版本号。');
      const manifest = updateManifestSchema.parse({
        ...incoming,
        assets: [...retained, ...assets],
      });
      const stagedManifest = join(stage, 'manifest.json');
      await writeFile(stagedManifest, JSON.stringify(manifest, null, 2), { mode: 0o600 });
      const dir = join(to, manifest.version);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await lstat(dir)).isDirectory()) throw new Error('安装包版本目录无效。');
      for (const asset of assets) await rename(join(stage, asset.name), join(dir, asset.name));
      await rename(stagedManifest, manifestPath);
      return manifest;
    } finally {
      await rm(lock, { recursive: true });
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    options: { platform: { type: 'string', multiple: true } },
    allowPositionals: true,
  });
  if (positionals.length !== 2)
    throw new Error(
      '用法: node scripts/publish-updates.mjs <已验收 Release 文件目录> <更新服务目录> [--platform <平台[,平台]>]',
    );
  const platforms = values.platform?.flatMap((value) => value.split(',').map((p) => p.trim()));
  const result = await publishUpdates(resolve(positionals[0]), resolve(positionals[1]), {
    platforms,
  });
  console.log({ version: result.version, platforms: result.assets.map((a) => a.platform) });
}
