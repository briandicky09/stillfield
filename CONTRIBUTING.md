# Contributing to Stillfield

Thanks for your interest. Stillfield screens videos, GIFs and web pages for flashing that can trigger seizures. See [README.md](README.md) for what it does, how to install it and how to use it.

## What you need

Node.js 22.18 or newer, and `ffmpeg` and `ffprobe` 4.4 or newer on your PATH for video tests. GIF and PNG tests do not need ffmpeg.

## Build

```sh
npm ci
npm run build
```

`npm ci` installs the dependencies (about 3 seconds on Linux, 10 seconds on Windows). `npm run build` compiles the TypeScript sources to `dist/` (about 2 seconds on Linux, 4 seconds on Windows). `npm run typecheck` checks types without building (about 1 second on Linux, 3 seconds on Windows).

## Test

```sh
npm test
```

This runs the whole suite (296 tests). Some tests need ffmpeg and the Chromium build from `npx playwright-core install chromium`; without them those tests are skipped. On a clean GitHub Linux runner (ubuntu-24.04) the full suite takes about 8 minutes and all tests pass. On Windows it takes about 13 minutes and 4 tests fail; the project's own CI runs only on Linux.

Note: the pinned `playwright-core` does not support ubuntu-26.04, which is what the `ubuntu-latest` label currently points to. Use ubuntu-24.04 or install a newer `playwright-core` for the browser tests.

For a faster check of the core colour and analysis code only:

```sh
npm run test:unit
```

## Picking an issue

Look for the [good first issue](https://github.com/draarivpatel-ui/stillfield/labels/good%20first%20issue) or [help wanted](https://github.com/draarivpatel-ui/stillfield/labels/help%20wanted) label. Ask in the issue that you take it, and it is then kept for you.

## Changes and tests

Every change needs a test that fails without it. Add the test in the same pull request as the change. Run the whole suite before opening a pull request.

## AI help

AI tools are fine when said openly in the pull request.

## License

By contributing you agree that your contribution is licensed under the MIT License in [LICENSE](LICENSE).
