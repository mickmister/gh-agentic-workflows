import('./probe.ts').then(({ run }) => run('post')).catch(() => {
  console.error('::error::CargoWall post probe failed; daemon continuity or pre/main/post audit evidence not verified.');
  process.exitCode = 1;
});
