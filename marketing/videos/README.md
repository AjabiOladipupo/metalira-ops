# Marketing videos

Source for the three Metalira Ops explainer videos. Each `NN-*.html` is a scene timeline drawn with `engine.js` and `common.css`, using the logos and Open Peeps art (CC0) in `assets/`.

Render (needs `pnpm install` for Playwright, and ffmpeg on the PATH):

```
node marketing/videos/render.cjs marketing/videos/01-clock-in-to-payslip.html marketing/videos/out/01-clock-in-to-payslip.mp4 30
```

`out/` (rendered MP4s) and `stills/` (frame checks) are not committed. Keep the finished MP4s in shared storage.

Marketing only: not part of the app build, lint or format checks.
