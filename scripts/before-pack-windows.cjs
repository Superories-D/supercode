// Prevent direct electron-builder invocation from bypassing build integrity.
module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { verifyWindowsBuild } = await import('./windows-release.mjs');
  await verifyWindowsBuild(context.packager.projectDir);
};
