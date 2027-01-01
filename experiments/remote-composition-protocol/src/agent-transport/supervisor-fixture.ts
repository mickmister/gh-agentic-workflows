// Synthetic process only: no ACP, agent, configuration, network or credentials.
const mode = process.argv[2];

if (mode === 'before-prompt') {
  process.send?.({ stage: 'session-start' });
} else if (mode === 'after-prompt') {
  for (const stage of ['session-start', 'session-ready', 'prompt-start', 'prompt-completed', 'dispose']) {
    process.send?.({ stage });
  }
} else {
  process.exit(2);
}

// Supervisor must expire even if loading/initialization or cleanup never settles.
setInterval(() => {}, 1_000);
