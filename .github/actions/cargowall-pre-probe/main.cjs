import('./probe.ts').then(({ run }) => run('main')).catch(() => {
  console.error('::error::CargoWall main probe failed; daemon continuity or fixed HTTPS request not verified.');
  process.exitCode = 1;
});
