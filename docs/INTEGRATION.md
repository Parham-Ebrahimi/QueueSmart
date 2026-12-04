# Assignment 3 integration notes

Notes from wiring the frontend to the Person 1–3 APIs and adding the notification endpoints. Assignment 4 stores accounts, services, queues, history, and notifications in SQLite (`server/data/queuesmart.sqlite` by default).

## What is wired

| Screen / action | API |
| --- | --- |
| Register / login | `POST /api/auth/register`, `POST /api/auth/login` |
| Service list, create, edit, delete | `GET/POST/PUT/DELETE /api/services` |
| Wait estimate | `GET /api/queues/:id/wait-time` |
| Join / leave / view queue | `POST .../join`, `POST .../leave`, `GET /api/queues/:serviceId` |
| Start service, serve next, remove, reorder | admin queue routes |
| History | `GET /api/users/:userId/history` |
| Notifications | `GET /api/users/:userId/notifications` |
| Admin reports | `GET /api/reports/overview`, `/participation`, `/services`, `/export` |
| Wait comparison + recommendations (Join Queue) | `GET /api/recommendations`, `GET /api/services/:id/recommendations` |

The Vite dev server proxies `/api` to `http://127.0.0.1:4000`. Both `npm run dev` (repo root) and `npm start` (in `server/`) need to be running.

## Notification behavior

The server writes a notice when a member joins a queue and when they reach position 2 (“Almost your turn”) or position 1 (“You’re next!”). Each of those front-of-line notices is stored once per visit so polling does not spam the same message. Ending a visit (served, left, removed) also writes a notice. Registered administrators get a “new visitor” notice on join.

`POST /api/notifications` was not added. Notices are created by queue actions. The UI marks them read with:

- `POST /api/users/:userId/notifications/:id/read`
- `POST /api/users/:userId/notifications/read-all`

Service create / edit / open / close notices still stay in the browser. Those are admin workspace events, not queue events.

## Issues we hit

1. **Server restart keeps SQLite state.** Notices and history stay in `server/data/queuesmart.sqlite`. Tokens from before the restart still work if the user row is still there. If you delete the database file, register again.

2. **One queue at a time.** A second join returns `ALREADY_IN_QUEUE` (409). The join screen already blocks this; the error still shows if the local ticket is out of date.

3. **Administrators cannot join.** Join and leave are user-only (`403`). That matches the A3 split. Admins manage the line from Queue Management.

4. **Wait time is based on the live position and the service's history.** Position 1 is 0 minutes. The Dashboard and Join Queue cards show what a new arrival can expect, and Queue Status shows the member's own remaining estimate.

5. **Same-browser admin + user is no longer enough for join notices.** In A2, join wrote into `localStorage` so an admin tab on the same machine saw it. Join notices now live on the server, keyed by user id. An admin only sees “new visitor” if that admin account was registered (so it exists in the user store).

6. **Malformed IDs use the shared validation error.** Spaces or symbols in `:userId` / `:serviceId` return `400` with `details`, not `404`. The frontend always sends ids it got from the API.

7. **No email or SMS.** Notices are JSON for the in-app center. They are also printed to the server log outside of tests.

## Service recommendations

Code: `server/src/modules/recommendations/`. Both endpoints need a signed-in user or admin and accept an optional `?limit=` (1–10, default 3).

- **Wait comparison.** Each service uses the same prediction as the queue view for someone joining now. `GET /api/recommendations` returns these rows sorted available-first, shortest wait first, plus `fastestServiceId`.
- **Compatibility.** Two services are interchangeable if they share a non-empty `category` (case-insensitive) or their name + description keywords overlap by at least 20% (Jaccard; common words like "service" and "desk" are ignored). Each suggestion lists its `reasons`.
- **Availability.** A service is unavailable if it is closed (`isOpen: false`), already past `openUntil`, or the wait would run past `openUntil` (server local time). Unavailable services are flagged in the comparison and never recommended.
- **Recommendation rule.** An alternative must be compatible, available, and save at least 5 minutes (`timeSavedMinutes`). If the chosen service itself is unavailable, every compatible available service is offered with `timeSavedMinutes: null`.
- **UI.** The Join Queue page shows a "Compare wait times" panel and, under each service with a faster match, a "Save ~N min with X" strip with a **Join instead** button. Suggestions are refreshed on the same 5-second poll as queues and hidden while the user is already in a queue.

## Reporting and historical wait times

The administrator-only Reports page reads participation, account profile names, and service data from SQLite. The reports support inclusive `startDate` / `endDate` (`YYYY-MM-DD`) and `serviceId` filters; CSV export uses the same filters and includes summary, participation, and service activity sections.

In Queue Management, click **Start service** when the first visitor begins their visit, then **Complete service** when they finish. QueueSmart records these events in `queue_entries` and copies the timestamps to `queue_history` when the visit ends. **Serve next** is still available for one-click completion. Those visits and older visits with missing timestamps cannot contribute measured durations.

The authenticated `GET /api/queues/:id/wait-time?position=…` endpoint reports the estimate, its source and sample count, and the service's historical averages. A completed visit contributes its waiting time from join to service start and its service duration from start to completion. The predictor uses the first group with at least three valid visits in this order.

1. Same weekday and four-hour time window
2. Same four-hour time window
3. Same weekday
4. All completed visits for the service

The average service duration provides a per-person estimate. With at least three visits that joined behind someone, the model averages this duration with the observed wait per person ahead to account for delays between visits. When the service has fewer than three measured visits, it uses the configured expected duration. The server multiplies the selected per-person estimate by the current number of people ahead and rounds to minutes. Set `QUEUE_TIME_ZONE` to the campus's IANA time zone to use campus hours when the server runs elsewhere. It defaults to the server's time zone.

## Running tests

```bash
cd server
npm test
npm run test:coverage
```

Coverage is set to stay at or above 70% (lines, statements, functions, branches). The HTML report is written to `server/coverage/`.
