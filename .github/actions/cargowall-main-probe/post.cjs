import('../cargowall-pre-probe/main-probe.ts').then(({ run }) => run('post')).catch(() => {
  console.error('::error::Regular CargoWall post proof failed; daemon continuity or main/post evidence not verified.');
  process.exitCode = 1;
});
