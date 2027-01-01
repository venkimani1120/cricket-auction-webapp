# cricket-auction-webapp
Cricket Player Auction web app: Node/Express + MongoDB, works on phones and laptops.

## Pages
- `/watch`: the guest page, which is the link to share. Viewers join with their name and watch the live auction, the squads and the chat.
- `/admin`: the auctioneer's page, behind the admin password. It has the seasons, master list, tournaments, teams, players, bidding and viewers.
- `/` redirects to `/watch`.

## Features
- **Master list** (admin): add players once, or import them from Excel (download the template). A mobile number can be registered only once. While you type a name or number, matching players already on the list are shown, so nobody gets added twice.
- **Seasons**: pick players from the master list to put them into a season's auction, and remove any player who hasn't been sold yet. Teams, bids and results are kept per season.
- **Live auction**: guests watch from phones or laptops; the auctioneer bids for captains and marks players sold or unsold. Squads can be exported to Excel or PDF.

## Run locally
```
npm install
MONGODB_URI="mongodb+srv://..." ADMIN_PASSWORD="secret" npm start   # http://localhost:3000
npm run dev   # same, reading .env and restarting on server changes
npm test      # smoke test, needs the same env vars
```

## Deploy on Render with MongoDB Atlas
1. **MongoDB Atlas**: create a free M0 cluster, add a database user, and under
   *Network Access* allow `0.0.0.0/0` (Render free instances have no fixed IP).
   Copy the `mongodb+srv://` connection string.
2. **Render**: *New → Blueprint*, pick this repo. `render.yaml` creates the web service.
   When asked, set `MONGODB_URI` (from step 1) and `ADMIN_PASSWORD`.
3. Render runs `npm ci`, starts `npm start`, and checks `/healthz` (which pings MongoDB)
   before switching traffic. Each push to `main` redeploys.

Optional env var: `MONGODB_DB` (default `cricket_auction`).
Note: on Render's free plan the service sleeps after 15 minutes idle, so the first load after that takes up to a minute.
