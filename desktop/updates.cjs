// The configured application server cannot establish the desktop installer's publisher.
// Keep the destination in the main process and give the renderer no installer capability.
const officialReleases = 'https://github.com/yumotu/astral-hub-public/releases';

function registerDesktopUpdates(ipcMain, { trusted, openExternal, platform, arch }) {
  let channel = null;
  if (platform === 'darwin' && ['arm64', 'x64'].includes(arch)) channel = 'mac-' + arch;
  if (platform === 'win32' && arch === 'x64') channel = 'win-x64';
  ipcMain.handle('astral:updates:platform', (event) => (trusted(event) ? channel : null));
  ipcMain.handle('astral:updates:releases', async (event, ...args) => {
    if (!trusted(event) || args.length) throw new Error('无法打开官方发布页。');
    await openExternal(officialReleases);
  });
}

module.exports = { registerDesktopUpdates };
