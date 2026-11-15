import {defineConfig} from 'vite';

// The packaged host allows only same-origin fonts, never data: URLs.
export default defineConfig({build:{assetsInlineLimit:0}});
