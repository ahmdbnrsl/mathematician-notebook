import {defineConfig} from '@playwright/test';
export default defineConfig({
  testDir:'./e2e',testMatch:'agent.spec.ts',fullyParallel:false,workers:1,retries:0,
  timeout:90_000,expect:{timeout:10_000},outputDir:'./test-results-agent',reporter:'list',
  use:{baseURL:'http://127.0.0.1:5173',browserName:'chromium',channel:'chromium',viewport:{width:1440,height:960},trace:'off',screenshot:'off',video:'off'},
});
