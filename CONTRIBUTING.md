# Contributing

You need Node.js 22.12+ and Python 3.8+.

```bash
npm install
npm run typecheck
npm test
npm run build
python -m unittest discover -s python/tests   # uses dist/, so build first
node scripts/smoke.mjs                        # installs the real packages in a temp folder
```

No test needs an API key or a model. `-m heuristic` runs the whole pipeline offline; it is a keyword matcher, so never quote its scores as model accuracy.

## Guidelines

- Add a test that fails without your change.
- Tool names, descriptions, datasets and model output are untrusted. Escape them in reports (`mdCell`, `escapeHtml`) and never put them in a shell command.
- Report numbers with the model, prompt count and run count. Say so when a difference could be chance.

## Releasing

1. Set the same version in `package.json` (`npm version X --no-git-tag-version`), `python/pyproject.toml`, `python/src/toolright/_version.py`, `action.yml` and the README status line. A test fails if they differ.
2. Update `CHANGELOG.md` and remove "not yet published" from the README status line.
3. Publish a GitHub release tagged `vX`. CI tests every platform, then publishes to npm, then PyPI.
