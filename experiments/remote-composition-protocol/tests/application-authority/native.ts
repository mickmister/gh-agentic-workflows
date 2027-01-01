const testConfig = 'tests/application-authority/vitest.config.ts';

if (process.env.NATIVE_TEST_CONFIG !== undefined && process.env.NATIVE_TEST_CONFIG !== testConfig) {
  throw new Error('test:native:authority refuses a conflicting NATIVE_TEST_CONFIG');
}

process.env.NATIVE_TEST_CONFIG = testConfig;

await import('../native-persistence/native.ts');
