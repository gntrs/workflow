# feeder

a small web app for a smart cat feeder. it shows when the next meal is, has a button to feed right now, and lists what the cat ate, day by day.

plain node 20, no dependencies.

## run it

```
npm start
```

then open http://127.0.0.1:4310. `PORT` changes the port, `DATA` points at another json file (default `data/db.json`). the server only listens on 127.0.0.1.

## test it

```
npm test
```

the tests start their own server on a free port with a temp copy of the data, so they never touch `data/db.json`.

## what is where

- `server.mjs` the http server and the api
- `lib/time.mjs` household time math (schedules are in the household's local time)
- `public/` the screen
- `data/db.json` schedules, feeds and settings
- `docs/device.md` how the feeder device behaves
- `docs/product.md` where the product is going

## api

- `GET /api/next` the next scheduled feed, or `{ "at": null }`
- `POST /api/feed` `{ "grams": 20 }` feeds now, 503 when the device is offline
- `GET /api/history` feeds grouped by day, newest first
- `GET /api/schedules`, `POST /api/schedules`, `PATCH /api/schedules/:id`
