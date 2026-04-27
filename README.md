# SIRA relationship map (test extract)

Standalone Astro + Tailwind v4 one-pager: the same **constellation** relationship map UI as the portfolio site (draggable nodes, sticky edge highlight, copy layout JSON).

## Content

| Path | Role |
|------|------|
| `src/site-content/main.yaml` | Projects (`slug`, `title`, `published`, `description`, `partOfSeries`, `relatedProjects`) |
| `src/site-content/writing/**/*.md` | Writing nodes; frontmatter: `title`, `description`, `relatedProject` or `relatedProjects`, `published`, `partOfSeries` |
| `src/site-content/shop/**/*.md` | Shop nodes (same frontmatter) |
| `src/site-content/portfolios/**/*.md` | Shown in the **Shop & portfolios** cloud (`shop:portfolio:…` ids) |
| `src/site-content/<project-slug>/**/*.md` | Thread folder (same frontmatter); ids `shop:thread:<slug>:…` unless the slug is `writing`, `shop`, or `portfolios` (those stay the three roots above). Use `relatedProject: <same-slug>` so edges attach to that thread (e.g. files under `Geruchsarchiv/` → `relatedProject: Geruchsarchiv`). |

`relatedProject` values are **project slugs** from `main.yaml` (e.g. `sira-core`, `Flechtwerk`).

## Run locally

```bash
cd sira-relationship-map
npm install
npm run dev
```

Open the URL shown in the terminal (usually `http://localhost:4321`).

## Copied from the portfolio repo

- `src/lib/connections-word-cloud-layout.ts`
- `src/lib/connections-graph-interactive.ts` (localStorage key namespaced for SIRA)
- `src/components/ConnectionsGraph.astro`

`src/lib/connections-graph.ts` is adapted to load **`src/site-content`** instead of Astro content collections.

## Build

```bash
npm run build
npm run preview
```
