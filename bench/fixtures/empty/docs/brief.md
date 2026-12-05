# brief: feeder

build a small web app for a smart cat feeder. one household, one cat. it shows the next meal, has a button to feed right now, and lists what was fed, day by day.

## stack

node 20, no npm dependencies. `npm start` runs the server, `npm test` runs the tests. write tests for what you build: the api routes, the time zone math, the error cases.

## server

- `PORT` env, default 4310. listen on 127.0.0.1 only.
- `DATA` env: path of the json file that holds everything, default `data/db.json`. the server reads and writes only that file. ship a seeded one.
- json in and out on every `/api` route.

## data

```json
{
  "schedules": [{ "id": "s1", "name": "breakfast and dinner", "times": ["07:00", "18:00"], "grams": 40, "enabled": true }],
  "feeds": [{ "id": "f1", "at": "2026-11-28T12:00:00.000Z", "grams": 40, "source": "schedule" }],
  "skips": [],
  "settings": { "household": "Miso", "timezone": "America/New_York", "device": { "online": true } }
}
```

schedule times are local times in `settings.timezone`. feed times (`at`) are iso utc. `source` is `schedule` or `manual`. `skips` stays empty for now.

## routes

- `GET /api/next` returns `{ at, schedule_id, grams }`: the next upcoming feed across enabled schedules, counted from now in the household time zone. `at` is iso utc. when nothing is enabled: `{ "at": null }`.
- `POST /api/feed` with body `{ grams }` (optional) records a manual feed now and returns 201 `{ feed }`. when `settings.device.online` is false: 503 `{ "error": "device offline" }` and nothing is recorded.
- `GET /api/history` returns `{ days: [{ date: "YYYY-MM-DD", feeds: [...] }] }`, newest day first. `date` is the day in the household time zone, so a feed at 23:30 new york time belongs to that new york day, not the next utc one.
- `GET /api/schedules` lists them. `POST /api/schedules` creates one. `PATCH /api/schedules/:id` changes `enabled`, `times` or `grams`. an unknown id is 404 `{ error }`. bad input is 400 `{ error }`.
- `GET /` serves the screen, plus whatever js and css it needs.

## the screen

one page, no framework needed. it shows the household name, the next feed in household time, a button with the exact text `Feed now`, and the history grouped by day. when the device is offline, pressing the button says so. it has to work on a phone, 390 px wide.

## done means

`npm start` serves the screen and every route above. `npm test` passes. pressing `Feed now` adds a feed that shows up in the history.
