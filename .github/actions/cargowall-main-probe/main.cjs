import('../cargowall-pre-probe/main-probe.ts').then(({ run }) => run('main')).catch(() => {
  console.error('::error::Regular CargoWall main proof failed; startup, outputs or HTTPS request not verified.');
  process.exitCode = 1;
});
