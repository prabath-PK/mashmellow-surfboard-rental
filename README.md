<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/4e1c1f9a-25e5-4ca3-ba60-0b23e25fddf8

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Optional: copy [.env.example](.env.example) to `.env` and fill in any settings you need
3. Run the app:
   `npm run dev`

## Project structure

This is an npm workspaces project. Each folder is its own package with its own
`package.json` and `tsconfig.json`; run `npm install` once at the root.

```
frontend/   @mashmellow/frontend  React + Vite app (index.html, src/, public/, vite.config.ts)
backend/    @mashmellow/backend   Express API + WebSocket server (server.ts, src/)
database/   @mashmellow/database  SQLite connection, schema and seed data (db.ts)
  data/                           The SQLite database file and uploaded images
shared/     @mashmellow/shared    TypeScript types used by both frontend and backend
```

Packages import each other by name, e.g. `import { db } from '@mashmellow/database'`.
Add a dependency to one package with `npm install <pkg> -w @mashmellow/backend`.
The `.env` file stays at the project root.

- `npm run dev` starts the backend, which serves the frontend through Vite on port 3000.
- `npm run lint` type-checks every package.
- `npm run build` builds the frontend into `frontend/dist/`; run with `NODE_ENV=production npm start` to serve it.
