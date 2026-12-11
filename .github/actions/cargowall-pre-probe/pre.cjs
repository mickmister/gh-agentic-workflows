import('./probe.ts').then(({ run }) => run('pre')).catch(() => {
  console.error('::error::CargoWall pre probe failed; readiness or fixed HTTPS request not verified.');
  process.exitCode = 1;
});
