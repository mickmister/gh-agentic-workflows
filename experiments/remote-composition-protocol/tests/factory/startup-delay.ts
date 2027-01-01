// Test-only cold bootstrap stand-in: delay module evaluation past the removed
// 15-second poll budget, without delaying HTTP responses or changing the store.
await new Promise(resolve => setTimeout(resolve, 16000));
