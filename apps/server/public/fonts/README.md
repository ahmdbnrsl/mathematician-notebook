# Bundled font notices

Unmodified Latin WOFF2 subsets from @fontsource/newsreader, @fontsource/inter and @fontsource/ibm-plex-mono, each pinned to 5.3.0 in package.json and pnpm-lock.yaml. Source: https://github.com/fontsource/font-files (fonts/google/newsreader, inter, ibm-plex-mono). Font project authors and full SIL Open Font License 1.1 notices are retained beside the files. No proprietary fonts are used.

Newsreader 400 roman/italic + 600 roman; Inter 400/600 roman; IBM Plex Mono 400 roman. Only these six files are distributed, with font-display:swap. CSS serves them from /fonts on the same localhost origin; no CDN or runtime network dependency. Non-Latin/mathematical glyphs may fall back to installed fonts. Static Newsreader subsets use their supplied optical instance; CSS optical sizing is enabled but does not turn static files into variable fonts.

To refresh intentionally: install the pinned packages, copy the named files from node_modules/@fontsource/<family>/files and their LICENSE notices. Do not copy the whole package or silently upgrade font versions.
